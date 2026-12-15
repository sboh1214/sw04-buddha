import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { adminMarketMakerSchema } from './admin-market-maker.js';
import { approvalReasonSchema } from './approvals.js';
import { coinAmountSchema } from './api/coin-amount.js';
import { cursorQuerySchema } from './api/pagination.js';
import { uuidSchema } from './api/uuid.js';
import { MAX_COIN_AMOUNT, ORDER_QTY_MAX } from './constants.js';
import { approvalStatusSchema } from './enums.js';
import { expectedAccountBodySchema } from './expected-account.js';
import { marketLiquiditySettingsSchema } from './market-liquidity.js';

export const MARKET_MAKER_CONTROL_KIND = 'market_maker_control';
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
export type MarketMakerDemandSnapshot = z.infer<typeof marketMakerDemandSnapshotSchema>;
const volumeSettings = z
  .object({
    maxLossCoin: positiveCoin,
    levels: marketLiquiditySettingsSchema.shape.levels,
    quantity: marketLiquiditySettingsSchema.shape.quantity,
    safetyTicks: marketLiquiditySettingsSchema.shape.safetyTicks,
  })
  .strict();
const cap = z.number().int().min(1).max(ORDER_QTY_MAX);
const legacySettings = z
  .object({ action: z.literal('settings'), settings: volumeSettings })
  .strict();
/** #426. Optional limits retain the current value if absent. The supply pair is atomic.
 * Only a distinct treasury request can add Coin. Protection settings are global. */
export const marketMakerSettingsChangeSchema = legacySettings
  .extend({
    settings: volumeSettings
      .extend({
        b: marketLiquiditySettingsSchema.shape.b.optional(),
        supplyIncreaseCap: cap.optional(),
        supplyDecreaseCap: cap.optional(),
        trialCap: cap.optional(),
      })
      .strict()
      .refine((v) => (v.supplyIncreaseCap === undefined) === (v.supplyDecreaseCap === undefined), {
        message: 'both supply caps are required together',
      }),
  })
  .strict();
type Settings = {
  b: number;
  maxLossCoin: bigint;
  levels: number;
  quantity: number;
  safetyTicks: number;
  supplyIncreaseCap: number | null;
  supplyDecreaseCap: number | null;
  trialCap: number | null;
};
/** Compare the actual deltas after resolving omitted fields from the locked version. */
export function marketMakerSettingsGroup(before: Settings, after: Settings) {
  const sensitivity = before.b !== after.b;
  const volume = (
    [
      'maxLossCoin',
      'levels',
      'quantity',
      'safetyTicks',
      'supplyIncreaseCap',
      'supplyDecreaseCap',
      'trialCap',
    ] as const
  ).some((key) => before[key] !== after[key]);
  return sensitivity ? (volume ? 'mixed' : 'sensitivity') : volume ? 'volume' : 'unchanged';
}
const otherChanges = [
  z.object({ action: z.literal('stop') }).strict(),
  z.object({ action: z.literal('resume') }).strict(),
  z
    .object({
      action: z.literal('increase'),
      additionalCoin: positiveCoin,
      demand: marketMakerDemandSchema,
    })
    .strict(),
] as const;
export const marketMakerControlChangeSchema = z.discriminatedUnion('action', [
  ...otherChanges,
  legacySettings,
]);

export type MarketMakerControlChange = z.infer<typeof marketMakerControlChangeSchema>;
export const requestMarketMakerControlBodySchema = expectedAccountBodySchema
  .extend({
    baseVersion: z.number().int().min(1).max(2_147_483_646),
    baseControlGeneration: generation,
    reason: approvalReasonSchema,
    change: marketMakerControlChangeSchema,
  })
  .strict()
  .meta({ id: 'RequestMarketMakerControlBody' });
export type RequestMarketMakerControlBody = z.infer<typeof requestMarketMakerControlBodySchema>;
export const applyMarketMakerSettingsBodySchema = requestMarketMakerControlBodySchema
  .extend({ change: marketMakerSettingsChangeSchema })
  .strict()
  .meta({ id: 'ApplyMarketMakerSettingsBody' });
export type ApplyMarketMakerSettingsBody = z.infer<typeof applyMarketMakerSettingsBodySchema>;
/** #422. This route is exclusively for the immediate stop and resume switch. */
export const switchMarketMakerBodySchema = requestMarketMakerControlBodySchema
  .extend({ change: z.object({ action: z.enum(['stop', 'resume']) }).strict() })
  .strict()
  .meta({ id: 'SwitchMarketMakerBody' });
export type SwitchMarketMakerBody = z.infer<typeof switchMarketMakerBodySchema>;
/** #420. One administrator approves a specific incident on its observed
 * liquidity and control versions. Only the server determines the trial size. */
export const approveMarketMakerTrialBodySchema = requestMarketMakerControlBodySchema
  .omit({ change: true })
  .extend({ incidentKey: z.string().regex(/^[0-9a-f]{64}$/) })
  .strict()
  .meta({ id: 'ApproveMarketMakerTrialBody' });
export type ApproveMarketMakerTrialBody = z.infer<typeof approveMarketMakerTrialBodySchema>;
/** #421. The observed control generation identifies the trial. The server
 * rechecks its observation, never taking a pass or supply limit from the caller. */
export const expandMarketMakerTrialBodySchema = requestMarketMakerControlBodySchema
  .omit({ change: true })
  .strict()
  .meta({ id: 'ExpandMarketMakerTrialBody' });
export type ExpandMarketMakerTrialBody = z.infer<typeof expandMarketMakerTrialBodySchema>;
export const decideMarketMakerControlBodySchema = expectedAccountBodySchema
  .extend({ reason: approvalReasonSchema })
  .strict()
  .meta({ id: 'DecideMarketMakerControlBody' });
export type DecideMarketMakerControlBody = z.infer<typeof decideMarketMakerControlBodySchema>;
export const marketMakerControlPayloadSchema = requestMarketMakerControlBodySchema
  .omit({ expectedAccountId: true, reason: true })
  .extend({
    change: z.discriminatedUnion('action', [...otherChanges, marketMakerSettingsChangeSchema]),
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
  'requester',
  'settings',
  'assets',
  'treasury',
  'insufficient_treasury',
  'allocation_limit',
  'capacity',
  'approval',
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
export const marketMakerControlRequestSchema = z
  .object({
    id: uuidSchema,
    marketId: uuidSchema,
    payload: marketMakerControlPayloadSchema,
    requestedBy: adminAccountActorSchema,
    reason: z.string(),
    requestedAt: z.iso.datetime(),
    status: approvalStatusSchema,
    decidedBy: adminAccountActorSchema.nullable(),
    decisionReason: z.string().nullable(),
    decidedAt: z.iso.datetime().nullable(),
    retractedAt: z.iso.datetime().nullable(),
    execution: marketMakerControlExecutionSchema.nullable(),
  })
  .meta({ id: 'MarketMakerControlRequest' });
export type MarketMakerControlRequest = z.infer<typeof marketMakerControlRequestSchema>;
export const marketMakerControlWriteSchema = z
  .object({ request: marketMakerControlRequestSchema, marketMaker: adminMarketMakerSchema })
  .meta({ id: 'MarketMakerControlWrite' });
export type MarketMakerControlWrite = z.infer<typeof marketMakerControlWriteSchema>;
export const marketMakerControlRequestsQuerySchema = cursorQuerySchema.extend({
  status: z.enum(['pending', 'all']).default('pending'),
});
export type MarketMakerControlRequestsQuery = z.infer<typeof marketMakerControlRequestsQuerySchema>;
