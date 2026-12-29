import * as z from 'zod';
import { coinAmountSchema } from './api/coin-amount.js';
import { marketLiquidityVersionSchema } from './market-liquidity.js';
import {
  marketMakerProtectionReasonSchema,
  marketMakerProtectionSignalSchema,
} from './market-maker-protection-signal.js';

const generation = z.string().regex(/^(0|[1-9]\d*)$/);
/** Whether every required bot setting is usable, and the keys of the ones to decide or correct. */
export const marketMakerSettingsStatusSchema = z
  .object({
    status: z.enum(['ready', 'undecided', 'invalid']),
    keys: z.array(z.string()),
  })
  .meta({ id: 'MarketMakerSettingsStatus' });
export type MarketMakerSettingsStatus = z.infer<typeof marketMakerSettingsStatusSchema>;
/** A completion fact, not a command or an inferred failure of an unfinished recall. */
const recallObservation = z.discriminatedUnion('status', [
  z.object({ status: z.literal('not_due') }),
  z.object({ status: z.literal('pending') }),
  z.object({
    status: z.literal('completed'),
    outcome: z.enum(['not_allocated', 'empty', 'transferred']),
    terminalStatus: z.enum(['settled', 'cancelled']),
    amountCoin: coinAmountSchema,
    ledgerEntryId: z
      .string()
      .regex(/^[1-9]\d*$/)
      .nullable(),
    completedAt: z.iso.datetime(),
  }),
]);
export const MARKET_MAKER_READINESS_BLOCKERS = [
  'market_not_open',
  'ledger_hold',
  'risk_settings_missing',
  'risk_settings_invalid',
  'intake_closed',
  'not_allocated',
  'disabled',
] as const;

/** #418. Only the admin surfaces read these five special states. Null
 * leaves ordinary quoting and transient waits to the runtime indicators. */
export const adminMarketMakerOperationSchema = z
  .object({
    state: z.enum(['protected', 'trial', 'manual_stop', 'fault', 'ended']).nullable(),
    fault: z
      .enum(['retry_exhausted', 'assets', 'ledger_hold', 'ledger_failure', 'execution_failed'])
      .nullable(),
    trialRequired: z.boolean(),
    /** #426. The latest trial has not been expanded, even if protection resumed. */
    trialCapLocked: z.boolean(),
    /** The incident a trial approval names; null when none waits for one. */
    incidentKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    /** The latest entry into protection, while the bot is still protected. */
    protection: z
      .object({
        reason: marketMakerProtectionReasonSchema,
        enteredAt: z.iso.datetime(),
        signal: marketMakerProtectionSignalSchema,
      })
      .nullable(),
    trial: z
      .object({
        limitQty: z.number().int().positive(),
        filledQty: z.number().int().nonnegative(),
        liveQty: z.number().int().nonnegative(),
        remainingQty: z.number().int().nonnegative(),
        /** #421. A pass permits a separate admin decision. Supply stays capped until then. */
        observation: z
          .object({
            status: z.enum(['waiting', 'observing', 'passed', 'expired']),
            startedAt: z.iso.datetime().nullable(),
            deadline: z.iso.datetime().nullable(),
            totalQty: generation,
            /** Positive for net YES purchases by the maker, negative for sales. */
            netQty: z.string().regex(/^(0|-?[1-9]\d*)$/),
            minQty: z.number().int().positive(),
            biasBp: z.number().int().min(0).max(10_000),
            windowSeconds: z.number().int().positive(),
          })
          .nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'AdminMarketMakerOperation' });
export type AdminMarketMakerOperation = z.infer<typeof adminMarketMakerOperationSchema>;

/** Private observations only: an old success is distinct from the conditions read now. */
export const adminMarketMakerSchema = z
  .object({
    marketId: z.uuid(),
    /** DB time is before close, with the market open or paused. */
    controlWindowOpen: z.boolean(),
    operation: adminMarketMakerOperationSchema,
    operationAsOf: z.iso.datetime(),
    config: marketLiquidityVersionSchema.nullable(),
    openedVersion: z.number().int().positive().nullable(),
    runtime: z
      .object({
        desiredEnabled: z.boolean(),
        controlGeneration: generation,
        generation,
        completedGeneration: generation,
        state: z.enum(['ready', 'waiting', 'stopped', 'error']),
        reason: z.string().nullable(),
        lastConfigVersion: z.number().int().positive(),
        lastAttemptAt: z.iso.datetime().nullable(),
        lastSuccessAt: z.iso.datetime().nullable(),
        lastFailureAt: z.iso.datetime().nullable(),
        lastError: z.string().nullable(),
        consecutiveFailures: z.number().int().nonnegative(),
        updatedAt: z.iso.datetime(),
      })
      .nullable(),
    settings: marketMakerSettingsStatusSchema,
    readiness: z.object({ blockers: z.array(z.enum(MARKET_MAKER_READINESS_BLOCKERS)) }),
    recall: recallObservation,
    recallAttempt: z
      .object({
        attempts: z.number().int().positive(),
        state: z.enum(['waiting', 'failed', 'completed']),
        reason: z
          .enum([
            'ledger_hold',
            'treasury_capacity',
            'books_inconsistent',
            'recall_inconsistent',
            'execution_failed',
          ])
          .nullable(),
        lastAttemptAt: z.iso.datetime(),
        lastFailureAt: z.iso.datetime().nullable(),
        lastFailureReason: z
          .enum(['books_inconsistent', 'recall_inconsistent', 'execution_failed'])
          .nullable(),
      })
      .nullable(),
    lastOpenAttempt: z
      .object({
        lastAttemptAt: z.iso.datetime(),
        reason: z.string().nullable(),
        requiredCoin: coinAmountSchema.nullable(),
        availableCoin: coinAmountSchema.nullable(),
        liquidityVersion: z.number().int().positive().nullable(),
        succeededAt: z.iso.datetime().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'AdminMarketMaker' });
export type AdminMarketMaker = z.infer<typeof adminMarketMakerSchema>;
