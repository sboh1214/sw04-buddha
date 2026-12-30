import * as z from 'zod';
import { adminMarketMakerSchema } from './admin-market-maker.js';
import { approvalReasonSchema } from './approvals.js';
import { coinAmountSchema } from './api/coin-amount.js';
import { uuidSchema } from './api/uuid.js';
import { MAX_COIN_AMOUNT, ORDER_QTY_MAX } from './constants.js';
import { expectedAccountBodySchema } from './expected-account.js';
import { type MarketLiquidityTerms, marketLiquiditySettingsSchema } from './market-liquidity.js';

/** Every stop, resume, settings change and budget increase: one admin, applied at once. */
export const MARKET_MAKER_OPERATION_KIND = 'market_maker_operation';
const positiveCoin = z
  .string()
  .regex(/^[1-9]\d{0,15}$/)
  .refine((v) => /^[1-9]\d{0,15}$/.test(v) && BigInt(v) <= MAX_COIN_AMOUNT);
const counter = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .max(20);
const generation = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine((v) => /^[1-9]\d{0,18}$/.test(v) && BigInt(v) < 9_223_372_036_854_775_807n);
export const marketMakerDemandSchema = z
  .object({
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    independentParticipants: approvalReasonSchema,
    bidirectionalTrading: approvalReasonSchema,
    actualDemand: approvalReasonSchema,
  })
  .strict()
  .refine((v) => Date.parse(v.from) < Date.parse(v.to), {
    path: ['to'],
    message: 'must follow from',
  });
export const marketMakerDemandSnapshotSchema = z
  .object({
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    capturedAt: z.iso.datetime(),
    lastFillId: counter,
    fillCount: counter,
    humanInvolvedFillCount: counter,
    humanHumanFillCount: counter,
    humanMakerFillCount: counter,
    distinctHumanAccounts: counter,
    humanBuyQty: counter,
    humanBuyCoin: counter,
    humanSellQty: counter,
    humanSellCoin: counter,
    firstFillAt: z.iso.datetime().nullable(),
    lastFillAt: z.iso.datetime().nullable(),
  })
  .strict();
const cap = z.number().int().min(1).max(ORDER_QTY_MAX);
/** #426. The whole set after the change. Only an increase adds Coin; protection values are global. */
export const marketMakerSettingsChangeSchema = z
  .object({
    action: z.literal('settings'),
    settings: z
      .object({
        b: marketLiquiditySettingsSchema.shape.b,
        maxLossCoin: positiveCoin,
        quantity: marketLiquiditySettingsSchema.shape.quantity,
        safetyTicks: marketLiquiditySettingsSchema.shape.safetyTicks,
        supplyIncreaseCap: cap,
        supplyDecreaseCap: cap,
        trialCap: cap,
      })
      .strict(),
  })
  .strict();
type Settings = Omit<MarketLiquidityTerms, 'budgetCoin'>;
/** The kind of change against the locked version. */
export function marketMakerSettingsGroup(before: Settings, after: Settings) {
  const sensitivity = before.b !== after.b;
  const volume = (
    [
      'maxLossCoin',
      'quantity',
      'safetyTicks',
      'supplyIncreaseCap',
      'supplyDecreaseCap',
      'trialCap',
    ] as const
  ).some((key) => before[key] !== after[key]);
  return sensitivity ? (volume ? 'mixed' : 'sensitivity') : volume ? 'volume' : 'unchanged';
}
const increaseChangeSchema = z
  .object({
    action: z.literal('increase'),
    additionalCoin: positiveCoin,
    demand: marketMakerDemandSchema,
  })
  .strict();

const controlBodySchema = expectedAccountBodySchema
  .extend({
    baseVersion: z.number().int().min(1).max(2_147_483_646),
    baseControlGeneration: generation,
    reason: approvalReasonSchema,
  })
  .strict();
export const applyMarketMakerSettingsBodySchema = controlBodySchema
  .extend({ change: marketMakerSettingsChangeSchema })
  .strict()
  .meta({ id: 'ApplyMarketMakerSettingsBody' });
export type ApplyMarketMakerSettingsBody = z.infer<typeof applyMarketMakerSettingsBodySchema>;
/** #422. This route is exclusively for the immediate stop and resume switch. */
export const switchMarketMakerBodySchema = controlBodySchema
  .extend({ change: z.object({ action: z.enum(['stop', 'resume']) }).strict() })
  .strict()
  .meta({ id: 'SwitchMarketMakerBody' });
export type SwitchMarketMakerBody = z.infer<typeof switchMarketMakerBodySchema>;
/** #130. More Coin from the treasury for one market's bot, with evidence of the demand for it. */
export const increaseMarketMakerBudgetBodySchema = controlBodySchema
  .extend({ change: increaseChangeSchema })
  .strict()
  .meta({ id: 'IncreaseMarketMakerBudgetBody' });
export type IncreaseMarketMakerBudgetBody = z.infer<typeof increaseMarketMakerBudgetBodySchema>;
/** #420. One administrator approves a specific incident on its observed
 * liquidity and control versions. Only the server determines the trial size. */
export const approveMarketMakerTrialBodySchema = controlBodySchema
  .extend({ incidentKey: z.string().regex(/^[0-9a-f]{64}$/) })
  .strict()
  .meta({ id: 'ApproveMarketMakerTrialBody' });
export type ApproveMarketMakerTrialBody = z.infer<typeof approveMarketMakerTrialBodySchema>;
/** #421. The observed control generation identifies the trial. The server
 * rechecks its observation, never taking a pass or supply limit from the caller. */
export const expandMarketMakerTrialBodySchema = controlBodySchema
  .strict()
  .meta({ id: 'ExpandMarketMakerTrialBody' });
export type ExpandMarketMakerTrialBody = z.infer<typeof expandMarketMakerTrialBodySchema>;
export const marketMakerControlPayloadSchema = controlBodySchema
  .omit({ expectedAccountId: true, reason: true })
  .extend({
    change: z.discriminatedUnion('action', [
      z.object({ action: z.literal('stop') }).strict(),
      z.object({ action: z.literal('resume') }).strict(),
      increaseChangeSchema,
      marketMakerSettingsChangeSchema,
    ]),
    beforeConfig: marketLiquiditySettingsSchema,
    beforeDesiredEnabled: z.boolean(),
    demandSnapshot: marketMakerDemandSnapshotSchema.nullable(),
  })
  .strict();
export type MarketMakerControlPayload = z.infer<typeof marketMakerControlPayloadSchema>;
export const MARKET_MAKER_CONTROL_REFUSALS = [
  'not_found',
  'not_allocated',
  'state',
  'close_passed',
  'held',
  'stale',
  'unchanged',
  'mixed_settings',
  'pause_required',
  'reconciliation',
  'trial_locked',
  /** A required bot setting is 미정 or out of order; the details name the keys. */
  'settings',
  /** The new values do not go together, or the evidence period is not over yet. */
  'invalid',
  'assets',
  'treasury',
  'insufficient_treasury',
  'allocation_limit',
  'capacity',
  /** 전체 봇 다시 켜기 of bots that are not stopped by 전체 봇 끄기 (the halt ratio is decided). */
  'not_stopped',
] as const;
export const marketMakerControlExecutionSchema = z
  .object({
    approvalId: uuidSchema,
    marketId: uuidSchema,
    action: z.enum(['stop', 'resume', 'settings', 'increase']),
    beforeVersion: z.number().int().positive(),
    afterVersion: z.number().int().positive(),
    beforeControlGeneration: generation,
    afterControlGeneration: counter,
    beforeDesiredEnabled: z.boolean(),
    afterDesiredEnabled: z.boolean(),
    additionalCoin: coinAmountSchema.nullable(),
    ledgerEntryId: counter.nullable(),
    performedAt: z.iso.datetime(),
  })
  .meta({ id: 'MarketMakerControlExecution' });
export type MarketMakerControlExecution = z.infer<typeof marketMakerControlExecutionSchema>;
export const marketMakerControlWriteSchema = z
  .object({ execution: marketMakerControlExecutionSchema, marketMaker: adminMarketMakerSchema })
  .meta({ id: 'MarketMakerControlWrite' });
export type MarketMakerControlWrite = z.infer<typeof marketMakerControlWriteSchema>;
